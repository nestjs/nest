import { ClientKafka } from '../client/client-kafka.js';
import {
  Cluster,
  GroupMember,
  GroupMemberAssignment,
  GroupState,
  MemberMetadata,
} from '../external/kafka.interface.js';
import {
  loadPackageCached,
  isString,
  isUndefined,
} from '@nestjs/common/internal';

let kafkaPackage: any = {};

export class KafkaReplyPartitionAssigner {
  readonly name = 'NestReplyPartitionAssigner';
  readonly version = 1;

  constructor(
    private readonly clientKafka: ClientKafka,
    private readonly config: {
      cluster: Cluster;
      groupId?: string;
    },
  ) {
    // ClientKafka loads kafkajs (createClient()) before it creates the assigner
    kafkaPackage = loadPackageCached(
      'kafkajs',
      KafkaReplyPartitionAssigner.name,
    );
  }

  /**
   * This process can result in imbalanced assignments
   * @param {array} members array of members, e.g: [{ memberId: 'test-5f93f5a3' }]
   * @param {array} topics
   * @param {Buffer} userData
   * @returns {array} object partitions per topic per member
   */
  public async assign(group: {
    members: GroupMember[];
    topics: string[];
  }): Promise<GroupMemberAssignment[]> {
    kafkaPackage = await kafkaPackage;
    const assignment = {};
    const previousAssignment = {};

    const decodedMembers = group.members.map(member =>
      this.decodeMember(member),
    );
    const sortedMemberIds = decodedMembers
      .map(member => member.memberId)
      .sort();

    // build the previous assignment and an inverse map of topic > partition > memberId for lookup
    decodedMembers.forEach(member => {
      if (
        !previousAssignment[member.memberId] &&
        Object.keys(member.previousAssignment).length > 0
      ) {
        previousAssignment[member.memberId] = member.previousAssignment;
      }
    });

    // build a collection of topics and partitions
    const topicsPartitions = group.topics.flatMap(topic => {
      const partitionMetadata =
        this.config.cluster.findTopicPartitionMetadata(topic);
      return partitionMetadata.map(m => ({
        topic,
        partitionId: m.partitionId,
      }));
    });

    // "group.topics" are the topics of the leader. The other members can
    // subscribe to different ones, e.g., while a new version is being deployed.
    const memberTopics = new Map(
      group.members.map(member => [
        member.memberId,
        this.decodeTopics(member) ?? group.topics,
      ]),
    );
    const otherTopics = new Set([...memberTopics.values()].flat());
    group.topics.forEach(topic => otherTopics.delete(topic));
    if (otherTopics.size > 0) {
      topicsPartitions.push(
        ...(await this.fetchTopicsPartitions([...otherTopics])),
      );
    }

    // create the new assignment by populating the members with the first partition of the topics
    sortedMemberIds.forEach(assignee => {
      if (!assignment[assignee]) {
        assignment[assignee] = Object.create(null);
      }

      // add topics to each member
      memberTopics.get(assignee)!.forEach(topic => {
        if (!assignment[assignee][topic]) {
          assignment[assignee][topic] = [];
        }

        // see if the topic and partition belong to a previous assignment
        if (
          previousAssignment[assignee] &&
          !isUndefined(previousAssignment[assignee][topic])
        ) {
          // take the minimum partition since replies will be sent to the minimum partition
          const firstPartition = previousAssignment[assignee][topic];

          // find and remove this topic and partition from the topicPartitions to be assigned later
          const topicsPartitionsIndex = topicsPartitions.findIndex(
            topicPartition => {
              return (
                topicPartition.topic === topic &&
                topicPartition.partitionId === firstPartition
              );
            },
          );

          // only keep a partition that exists and is not taken yet, otherwise
          // the member gets a free partition below
          if (topicsPartitionsIndex !== -1) {
            // create the assignment with the first partition
            assignment[assignee][topic].push(firstPartition);
            // remove inline
            topicsPartitions.splice(topicsPartitionsIndex, 1);
          }
        }
      });
    });

    // check for member topics that have a partition length of 0
    sortedMemberIds.forEach(assignee => {
      memberTopics.get(assignee)!.forEach(topic => {
        // only continue if there are no partitions for assignee's topic
        if (assignment[assignee][topic].length === 0) {
          // find the first partition for this topic
          const topicsPartitionsIndex = topicsPartitions.findIndex(
            topicPartition => {
              return topicPartition.topic === topic;
            },
          );

          if (topicsPartitionsIndex !== -1) {
            // find and set the topic partition
            const partition =
              topicsPartitions[topicsPartitionsIndex].partitionId;

            assignment[assignee][topic].push(partition);

            // remove this partition from the topics partitions collection
            topicsPartitions.splice(topicsPartitionsIndex, 1);
          }
        }
      });
    });

    // then balance out the rest of the topic partitions across the members
    // that subscribe to the topic
    const insertAssignmentsByTopic = (topicPartition, i) => {
      const assignees = sortedMemberIds.filter(
        memberId => assignment[memberId][topicPartition.topic],
      );
      const assignee = assignees[i % assignees.length];

      assignment[assignee][topicPartition.topic].push(
        topicPartition.partitionId,
      );
    };

    // build the assignments
    topicsPartitions.forEach(insertAssignmentsByTopic);

    // encode the end result
    return Object.keys(assignment).map(memberId => ({
      memberId,
      memberAssignment: kafkaPackage.AssignerProtocol.MemberAssignment.encode({
        version: this.version,
        assignment: assignment[memberId],
      }),
    }));
  }

  public protocol(subscription: {
    topics: string[];
    userData: Buffer;
  }): GroupState {
    const stringifiedUserData = JSON.stringify({
      previousAssignment: this.getPreviousAssignment(),
    });
    subscription.userData = Buffer.from(stringifiedUserData);

    return {
      name: this.name,
      metadata: kafkaPackage.AssignerProtocol.MemberMetadata.encode({
        version: this.version,
        topics: subscription.topics,
        userData: subscription.userData,
      }),
    };
  }

  public getPreviousAssignment() {
    return this.clientKafka.getConsumerAssignments();
  }

  public decodeMember(member: GroupMember) {
    // kafkaPackage must be resolved before calling this method
    // (it is resolved in assign() which calls decodeMember)
    let memberMetadata: MemberMetadata;
    try {
      memberMetadata = kafkaPackage.AssignerProtocol.MemberMetadata.decode(
        member.memberMetadata,
      ) as MemberMetadata;
    } catch {
      return { memberId: member.memberId, previousAssignment: {} };
    }

    return {
      memberId: member.memberId,
      previousAssignment: this.decodePreviousAssignment(
        memberMetadata.userData,
      ),
    };
  }

  private decodeTopics(member: GroupMember): string[] | undefined {
    try {
      return kafkaPackage.AssignerProtocol.MemberMetadata.decode(
        member.memberMetadata,
      ).topics.filter(isString);
    } catch {
      return undefined;
    }
  }

  /**
   * The cluster only holds the metadata of the topics of the leader. If the
   * leader cannot get that of the others, e.g., because it is not authorized to,
   * the partitions of these topics are not assigned.
   */
  private async fetchTopicsPartitions(topics: string[]) {
    const { cluster, groupId } = this.config;
    try {
      // any broker can answer, but the leader has just reached the coordinator
      const coordinator = await cluster.findGroupCoordinator({
        groupId: groupId!,
      });
      const { topicMetadata } = await coordinator.metadata(topics);
      return topicMetadata.flatMap(({ topic, partitionMetadata }) =>
        partitionMetadata.map(({ partitionId }) => ({ topic, partitionId })),
      );
    } catch {
      return [];
    }
  }

  /**
   * The metadata carried by a group member is chosen by that member, so it is
   * parsed defensively: malformed or missing data must not make the rebalance
   * fail, as a group that never stabilizes leaves the client unable to consume
   * replies. Anything that is not a `previousAssignment` record degrades to an
   * empty assignment (the member is then treated as new).
   */
  private decodePreviousAssignment(
    userData: Buffer | undefined,
  ): Record<string, unknown> {
    const rawUserData = userData?.toString();
    if (!rawUserData) {
      return {};
    }
    try {
      const previousAssignment = (
        JSON.parse(rawUserData) as { previousAssignment?: unknown }
      )?.previousAssignment;
      return previousAssignment &&
        typeof previousAssignment === 'object' &&
        !Array.isArray(previousAssignment)
        ? (previousAssignment as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
}
